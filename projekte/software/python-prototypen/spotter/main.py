import json
from copy import deepcopy
from os import system
import geopandas as gpd
import time
import math
from shapely.geometry import Point, Polygon


dist = 0.0004
minParkingArea = 25000000

outputtemplate = {
  "type": "FeatureCollection",
  "generator": "overpass-turbo",
  "copyright": "The data included in this document is from www.openstreetmap.org. The data is made available under ODbL.",
  "timestamp": "2025-01-31T08:16:11Z",
  "features": []}
starttime = time.time()


def importdata():
    data = json.load(open("export.geojson","r",encoding="utf-8"))["features"]
    wohn = []
    spot = []
    for feat in data:
        try:
            if feat["geometry"]["type"] == "Polygon" and feat["properties"]["landuse"] == "residential":
                wohn.append(feat)
            else:
                spot.append(feat)
        except KeyError as e:
            spot.append(feat)
            continue
    return wohn,spot
    print()

wohn,spots = importdata()


good = []
outputlinktemplate = "https://www.openstreetmap.org/?mlat=lat&mlon=lng"
outputstr = ""


def printprogress(cur,total):
    curtime = time.time()
    timeelapsed = curtime-starttime
    lenghtbar = 40
    perc = round((cur/total)*100,2)
    system("cls")
    print("/" * int(lenghtbar*cur/total) + " " * int(lenghtbar-(lenghtbar*cur/total)) + "| " + str(perc) + "%")
        
    
                    
def CheckInWohn(checkspot):
    global wohn
    """for w in wohn:
        outputtemplate["features"].append(w)
        for wpoint in w["geometry"]["coordinates"][0]:
            #print(str(round(checkspot[0] - wpoint[0],5)) + " | " + str(round(checkspot[1] - wpoint[1],5)),end=" | ")
            if (checkspot[0] - wpoint[0]) <= dist and (checkspot[0] - wpoint[0]) >= -dist:
                #print("Check",end=" | ")
                if (checkspot[1] - wpoint[1]) <= dist and (checkspot[1] - wpoint[1]) >= -dist:
                    #print("Check False")
                    return False
    else:
        #print("True")
        return True"""

def geographic_to_cartesian(latitude, longitude):
    # Umrechnung von Grad in Bogenmaß
    lat_rad = math.radians(latitude)
    lon_rad = math.radians(longitude)
    
    # Radius der Erde in Kilometern
    R = 6371  # mittlerer Erdradius
    
    # Umrechnung der geografischen Koordinaten in kartesische Koordinaten
    x = R * lon_rad * math.cos(lat_rad)
    y = R * lat_rad
    
    return x, y


def polygon_area(polygon):
    
    
    num_vertices = len(polygon)
    if num_vertices < 3:
        return 0  # Ein Polygon muss mindestens 3 Punkte haben
    
    area = 0
    for i in range(num_vertices):
        x1, y1 = geographic_to_cartesian(polygon[i][0],polygon[i][1])
        x2, y2 = geographic_to_cartesian(polygon[(i + 1) % num_vertices][0],polygon[(i + 1) % num_vertices][1])
        area += math.radians(x1) * math.radians(y2) - math.radians(x2) * math.radians(y1)
    retval = abs(area) * (6378137 ** 2) / 2
    return retval

def is_point_in_polygon_with_buffer(point_coords, polygon_coords):
    global dist
    # Punkt und Polygon aus den übergebenen Koordinaten erstellen
    point = Point(point_coords)
    polygon = Polygon(polygon_coords)
    
    # Erstelle einen Puffer um den Punkt mit der angegebenen Distanz
    point_with_buffer = point.buffer(dist)
    
    # Überprüfe, ob der Puffer des Punktes das Polygon schneidet
    return point_with_buffer.intersects(polygon)

def point_in_polygon(point, polygon):
    global dist
    num_vertices = len(polygon)
    x, y = point[0], point[1]
    inside = False

    p1 = polygon[0]
    
    for i in range(1, num_vertices + 1):
        p2 = polygon[i % num_vertices]

        min_y = min(p1[1], p2[1]) - dist
        max_y = max(p1[1], p2[1]) + dist
        min_x = min(p1[0], p2[0]) - dist
        max_x = max(p1[0], p2[0]) + dist

        if min_y < y <= max_y and x <= max_x:
            if p1[1] != p2[1]:
                x_intersection = (y - p1[1]) * (p2[0] - p1[0]) / (p2[1] - p1[1]) + p1[0]
                if x < x_intersection + dist:
                    inside = not inside
                    break
        
        p1 = p2
    
    return inside

def CheckValidSpot(checkspot,w):
    
    try:
        if len(checkspot[0]) > 2:
            polyarea = polygon_area(checkspot[0])
            for vertice in checkspot[0]:
                
                if is_point_in_polygon_with_buffer(vertice,w["geometry"]["coordinates"][0]) or polyarea < minParkingArea:
                    return False
        else:
            
            if is_point_in_polygon_with_buffer(checkspot,w["geometry"]["coordinates"][0]):
                return False
    except TypeError:
        if is_point_in_polygon_with_buffer(checkspot,w["geometry"]["coordinates"][0]):
                return False
    return True

counter = 0
total = len(spots)
for spot in spots:
    counter += 1
    printprogress(counter,total)
    checkspot = spot["geometry"]["coordinates"]
    for w in wohn:
        if not CheckValidSpot(checkspot,w):
            print("invalid")
            break
        
        
           
        else:
            print("valid")
            good.append(spot)
            break


#outputtemplate["features"] = good
for i in good:
    outputtemplate["features"].append(i)
    try:
        if len(i["geometry"]["coordinates"][0]) > 2:
            outputlink = deepcopy(outputlinktemplate).replace("lat",str(i["geometry"]["coordinates"][0][0][1]))
            outputlink = outputlink.replace("lng",str(i["geometry"]["coordinates"][0][0][0]))
        else:
            outputlink = deepcopy(outputlinktemplate).replace("lat",str(i["geometry"]["coordinates"][1]))
            outputlink = outputlink.replace("lng",str(i["geometry"]["coordinates"][0]))
    except TypeError:
        outputlink = deepcopy(outputlinktemplate).replace("lat",str(i["geometry"]["coordinates"][1]))
        outputlink = outputlink.replace("lng",str(i["geometry"]["coordinates"][0]))
    outputstr += outputlink + "\n"

#outputtemplate["features"].append(wohn)
file = open("outputlink.txt","+w")
file.write(outputstr)
file.close()


json.dump(outputtemplate,fp=open("output.geojson","+w"),indent=4)
print("done")